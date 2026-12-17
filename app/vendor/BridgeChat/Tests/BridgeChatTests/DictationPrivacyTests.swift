import XCTest
@testable import BridgeChat

/// Where dictation runs (work-ready plan B6; to-do #836: one choice in Settings, "Where your voice goes when you tap
/// Speak"), with a stub recognizer (no Speech framework here).
final class DictationPrivacyTests: XCTestCase {
    struct StubRecognizer: OnDeviceRecognizing { var supportsOnDeviceRecognition: Bool }
    /// GET /v1/jobs with its `transcribe` flag.
    final class JobsStub: ChatTransport, @unchecked Sendable {
        let transcribe: Bool
        init(transcribe: Bool) { self.transcribe = transcribe }
        func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
            let l = "{\"ok\":true,\"transcribe\":\(transcribe)}"
            return (200, AsyncThrowingStream { c in c.yield(l); c.finish() })
        }
    }

    private func fresh(_ values: [String: Any] = [:]) -> UserDefaults {
        let name = "dictation-privacy-" + UUID().uuidString
        let d = UserDefaults(suiteName: name)!
        addTeardownBlock { d.removePersistentDomain(forName: name) }
        for (k, v) in values { d.set(v, forKey: k) }
        return d
    }

    func testKeptOnTheDeviceRefusesARecognizerThatNeedsAppleServers() {
        let why = DictationPrivacy.refusal(StubRecognizer(supportsOnDeviceRecognition: false), keepOnDevice: true, device: "Mac")
        XCTAssertEqual(why, "This Mac can't recognise speech by itself. To dictate, pick Apple's servers under Dictation in Settings.")
        XCTAssertNil(DictationPrivacy.refusal(StubRecognizer(supportsOnDeviceRecognition: true), keepOnDevice: true))
        XCTAssertNil(DictationPrivacy.refusal(StubRecognizer(supportsOnDeviceRecognition: true), keepOnDevice: false))
        XCTAssertNil(DictationPrivacy.refusal(StubRecognizer(supportsOnDeviceRecognition: false), keepOnDevice: false), "Apple's servers, as before")
    }

    /// Nothing ever chosen (story #240): a device that recognises speech itself keeps it there, no clip for the Mac even
    /// when the bridge has the add-on; one that cannot keeps its Speak button and its Mac's pass, once the bridge said it
    /// has the add-on.
    func testNeverChosenStaysOnADeviceThatCanAndTheMacNeedsTheAddOn() {
        for supports in [true, false] {
            let d = fresh([DictationRefine.offeredKey: true])
            XCTAssertFalse(DictationPrivacy.keepOnDevice(d, supportsOnDevice: supports))
            XCTAssertEqual(DictationRefine.macRuns(d, supportsOnDevice: supports), !supports, "story #240: this device only, where it can")
            XCTAssertNil(d.object(forKey: DictationPrivacy.keepOnDeviceKey), "nothing saved for a choice nobody made")
            XCTAssertNil(d.object(forKey: DictationRefine.useMacKey))
            d.removeObject(forKey: DictationRefine.offeredKey)
            XCTAssertFalse(DictationRefine.macRuns(d, supportsOnDevice: supports), "not asked yet: no clip")
            d.set(false, forKey: DictationRefine.offeredKey)
            XCTAssertFalse(DictationRefine.macRuns(d, supportsOnDevice: supports), "no add-on: no clip")
        }
    }

    /// The old switches, every combination (old "never leaves" × old "Use my Mac" × was the Mac's switch showing × can
    /// the device recognise speech itself): what Speak did before is what it does after.
    func testTheOldSwitchesMigrate() {
        struct Case { let old: Bool; let mac: Bool?; let offered: Bool; let supports: Bool; let keep: Bool; let macRuns: Bool; let why: String }
        let cases = [
            Case(old: false, mac: nil, offered: true, supports: true, keep: false, macRuns: false, why: "he let it leave, but never picked the Mac: this device (story #240)"),
            Case(old: false, mac: false, offered: true, supports: false, keep: false, macRuns: false, why: "Apple's servers, no Mac: as he had it"),
            Case(old: true, mac: false, offered: true, supports: true, keep: true, macRuns: false, why: "never leaves, Mac off: kept on the device"),
            Case(old: true, mac: nil, offered: false, supports: true, keep: true, macRuns: false, why: "never leaves, and no Mac's switch was ever shown: kept"),
            Case(old: true, mac: nil, offered: true, supports: true, keep: false, macRuns: false, why: "both on, the Mac's never picked: this device (story #240)"),
            Case(old: true, mac: true, offered: true, supports: true, keep: false, macRuns: true, why: "both on by hand: the same"),
            Case(old: true, mac: true, offered: true, supports: false, keep: true, macRuns: false, why: "it refused to start before; it never opens Apple's servers by itself"),
        ]
        for c in cases {
            var v: [String: Any] = [DictationPrivacy.localOnlyKey: c.old, DictationRefine.offeredKey: c.offered]
            if let m = c.mac { v[DictationRefine.useMacKey] = m }
            let d = fresh(v)
            XCTAssertEqual(DictationPrivacy.keepOnDevice(d, supportsOnDevice: c.supports), c.keep, c.why)
            XCTAssertEqual(DictationRefine.macRuns(d, supportsOnDevice: c.supports), c.macRuns, c.why)
            XCTAssertEqual(d.object(forKey: DictationPrivacy.keepOnDeviceKey) as? Bool, c.keep, "saved once")
            XCTAssertEqual(d.object(forKey: DictationPrivacy.localOnlyKey) as? Bool, c.old, "the old value is left where it is")
            XCTAssertEqual(d.object(forKey: DictationRefine.useMacKey) as? Bool, c.mac, "the Mac's own value is not touched")
            // saved: a Mac that turns up later, or goes away, moves nothing
            d.set(!c.offered, forKey: DictationRefine.offeredKey)
            XCTAssertEqual(DictationPrivacy.keepOnDevice(d, supportsOnDevice: !c.supports), c.keep, "it never moves again")
        }
    }

    func testWhatHeSetsNowWins() {
        let d = fresh([DictationPrivacy.localOnlyKey: false, DictationRefine.useMacKey: true, DictationRefine.offeredKey: true])
        DictationPrivacy.setKeepOnDevice(true, d)
        XCTAssertTrue(DictationPrivacy.keepOnDevice(d, supportsOnDevice: true))
        XCTAssertFalse(DictationRefine.macRuns(d, supportsOnDevice: true), "kept on the device: no clip for the Mac, whatever its switch says")
        XCTAssertTrue(DictationRefine.useMac(d), "its own value is kept for later")
        DictationPrivacy.setKeepOnDevice(false, d)
        XCTAssertTrue(DictationRefine.macRuns(d, supportsOnDevice: true))
    }

    // MARK: the rows Settings draws

    private func rows(_ d: UserDefaults, speech: Bool = true, supports: Bool = true, onMac: Bool = false) -> [DictationSetting] {
        DictationSetting.rows(d, speech: speech, supportsOnDevice: supports, device: "iPad", onMac: onMac)
    }
    private func picked(_ r: [DictationSetting]) -> [String] { r.filter { $0.kind == .choice && $0.on }.map(\.label) }
    private func help(_ r: [DictationSetting], _ key: String) -> String? { r.first { $0.key == key }?.help }

    /// One choice of the outcomes that differ, exactly one picked, and a pick is what then happens.
    func testADeviceThatRecognisesSpeechChoosesBetweenItselfAndTheMac() {
        let d = fresh([DictationRefine.offeredKey: true])
        var r = rows(d)
        XCTAssertEqual(r.map(\.kind), [.note, .choice, .choice])
        XCTAssertEqual(r.map(\.label), ["Where your voice goes when you tap Speak.", "This iPad only", "This iPad, then your Mac"])
        XCTAssertEqual(picked(r), ["This iPad only"], "story #240: nothing chosen, this iPad only")
        XCTAssertEqual(help(r, DictationSetting.deviceKey), "This iPad writes the words, and nothing leaves it.")
        XCTAssertEqual(help(r, DictationSetting.macKey), "This iPad writes the words. When you finish speaking, the recording goes to your own Mac, and the Mac's more accurate words replace them.")

        DictationSetting.set(DictationSetting.deviceKey, true, d)
        r = rows(d)
        XCTAssertEqual(picked(r), ["This iPad only"])
        XCTAssertTrue(DictationPrivacy.keepOnDevice(d, supportsOnDevice: true)); XCTAssertFalse(DictationRefine.macRuns(d, supportsOnDevice: true))

        DictationSetting.set(DictationSetting.macKey, true, d)
        XCTAssertEqual(picked(rows(d)), ["This iPad, then your Mac"])
        XCTAssertTrue(DictationRefine.macRuns(d, supportsOnDevice: true))
        DictationSetting.set(DictationSetting.deviceKey, false, d)   // a switch-off is not a pick
        XCTAssertEqual(picked(rows(d)), ["This iPad, then your Mac"])
    }

    func testTheOldSwitchesShowAsTheOutcomeTheyHad() {
        // "never leaves" off and "Use my Mac" off on a device that recognises speech itself: nothing left it
        XCTAssertEqual(picked(rows(fresh([DictationPrivacy.localOnlyKey: false, DictationRefine.useMacKey: false, DictationRefine.offeredKey: true]))), ["This iPad only"])
        XCTAssertEqual(picked(rows(fresh([DictationPrivacy.localOnlyKey: true, DictationRefine.useMacKey: false, DictationRefine.offeredKey: true]))), ["This iPad only"])
        XCTAssertEqual(picked(rows(fresh([DictationPrivacy.localOnlyKey: true, DictationRefine.offeredKey: true]))), ["This iPad only"], "both on, the Mac's never picked (story #240)")
        XCTAssertEqual(picked(rows(fresh([DictationPrivacy.localOnlyKey: true, DictationRefine.useMacKey: true, DictationRefine.offeredKey: true]))), ["This iPad, then your Mac"], "a saved pick is kept")
        XCTAssertEqual(picked(rows(fresh([DictationPrivacy.localOnlyKey: false, DictationRefine.useMacKey: false, DictationRefine.offeredKey: true]), supports: false)), ["Apple's servers"])
    }

    func testADeviceThatCannotRecogniseSpeechIsOfferedAppleAndNeverADeadOption() {
        let d = fresh([DictationRefine.offeredKey: true])
        var r = rows(d, supports: false)
        XCTAssertEqual(r.map(\.label), ["Where your voice goes when you tap Speak. This iPad can't recognise speech by itself.", "Apple's servers", "Apple's servers, then your Mac"])
        XCTAssertEqual(picked(r), ["Apple's servers, then your Mac"])
        XCTAssertEqual(help(r, DictationSetting.appleKey), "Your voice is sent to Apple, which writes the words.")
        XCTAssertEqual(help(r, DictationSetting.macKey), "Your voice is sent to Apple, which writes the words. When you finish speaking, the recording also goes to your own Mac, and the Mac's more accurate words replace them.")
        DictationSetting.set(DictationSetting.appleKey, true, d)
        XCTAssertEqual(picked(rows(d, supports: false)), ["Apple's servers"])
        XCTAssertFalse(DictationRefine.macRuns(d, supportsOnDevice: false)); XCTAssertFalse(DictationPrivacy.keepOnDevice(d, supportsOnDevice: false))
        // his saved "kept on the device" is shown there, with why Speak will not start, until he picks another
        DictationPrivacy.setKeepOnDevice(true, d)
        r = rows(d, supports: false)
        XCTAssertEqual(picked(r), ["This iPad only"])
        XCTAssertEqual(help(r, DictationSetting.deviceKey), "Not working: Speak will not start. Pick another option below to use Speak.")
    }

    /// Story #240: the Mac's option is shown only once the bridge said it has the Dictation add-on. Not offered, or not
    /// asked yet: no Mac option, and a device that recognises speech itself has one outcome left, said in a line.
    func testTheMacOptionShowsOnlyWhenTheBridgeHasTheAddOn() {
        for offered in [true, false, nil] as [Bool?] {
            var v: [String: Any] = [DictationRefine.useMacKey: true]   // he had picked the Mac
            if let offered { v[DictationRefine.offeredKey] = offered }
            let d = fresh(v)
            let r = rows(d), apple = rows(d, supports: false)
            if offered == true {
                XCTAssertEqual(r.map(\.label), ["Where your voice goes when you tap Speak.", "This iPad only", "This iPad, then your Mac"])
                XCTAssertEqual(picked(r), ["This iPad, then your Mac"], "his pick is kept")
                XCTAssertEqual(picked(apple), ["Apple's servers, then your Mac"])
            } else {
                XCTAssertEqual(r.map(\.kind), [.note], "\(String(describing: offered)): one outcome, a line")
                XCTAssertEqual(r.first?.label, "When you tap Speak, this iPad writes the words, and nothing leaves it.")
                XCTAssertEqual(apple.map(\.label), ["When you tap Speak, your voice is sent to Apple, which writes the words. This iPad can't recognise speech by itself."])
                XCTAssertFalse(r.contains { $0.label.contains("Mac") || $0.help.contains("add-on") }, "no Mac, no add-on warning")
                XCTAssertFalse(DictationRefine.macRuns(d, supportsOnDevice: true)); XCTAssertFalse(DictationRefine.macRuns(d, supportsOnDevice: false))
            }
            XCTAssertEqual(r.map(\.warn).filter { $0 }, [])
        }
        let dead = fresh([DictationRefine.offeredKey: true]); DictationPrivacy.setKeepOnDevice(true, dead)
        XCTAssertEqual(rows(dead, supports: false).map(\.warn), [false, true, false, false], "kept on a device that cannot: the picked option says it is not working")
    }

    /// Story #240: Settings asks the bridge each time it opens and saves the answer; no answer leaves what was saved.
    func testAskingTheBridgeSavesItsAnswer() async {
        let d = fresh()
        let yes = BridgeClient(config: BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "k"), transport: JobsStub(transcribe: true))
        let answer = await DictationRefine.ask(yes, d, relay: false)
        XCTAssertEqual(answer, true); XCTAssertEqual(DictationRefine.offered(d), true)
        let no = BridgeClient(config: BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "k"), transport: JobsStub(transcribe: false))
        _ = await DictationRefine.ask(no, d, relay: false)
        XCTAssertEqual(DictationRefine.offered(d), false, "the add-on went away: the option goes")
        let down = BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k"))
        let none = await DictationRefine.ask(down, d, relay: false)
        XCTAssertNil(none); XCTAssertEqual(DictationRefine.offered(d), false, "no answer: what was saved stays")
    }

    /// To-do #1273: a bridge profile keeps only its answer about the add-on; the choice is the device's and a switch
    /// never touches it. A bridge without the add-on hides the Mac's option; one with it shows the same pick again.
    func testAProfileKeepsOnlyTheAddOnAnswer() {
        let d = fresh([DictationRefine.useMacKey: true, DictationRefine.offeredKey: true, DictationPrivacy.keepOnDeviceKey: false, DictationPrivacy.localOnlyKey: true])
        let a = DictationPrivacy.profileValues(d)
        XCTAssertEqual(a, [DictationRefine.offeredKey: true], "the choice and the old switch are not a profile's")
        DictationPrivacy.adoptProfileValues(nil, d)
        XCTAssertEqual(DictationPrivacy.profileValues(d), [:], "a new bridge has not been asked yet")
        XCTAssertEqual(d.object(forKey: DictationRefine.useMacKey) as? Bool, true, "the choice stays")
        XCTAssertEqual(d.object(forKey: DictationPrivacy.keepOnDeviceKey) as? Bool, false, "the choice stays")
        XCTAssertEqual(picked(rows(d)), [], "not asked yet: one line")
        DictationPrivacy.adoptProfileValues([DictationRefine.offeredKey: false], d)
        XCTAssertEqual(rows(d).map(\.key), [DictationSetting.headKey], "no add-on: the Mac's option is hidden")
        XCTAssertFalse(DictationRefine.macRuns(d, supportsOnDevice: true), "and nothing goes to the Mac")
        DictationPrivacy.adoptProfileValues(a, d)
        XCTAssertEqual(picked(rows(d)), ["This iPad, then your Mac"], "a bridge with the add-on: the same pick")
    }

    func testOnAMacOneOutcomeIsALineNotAChoiceAndNoRealDictationDrawsNothing() {
        let d = fresh([DictationRefine.offeredKey: true])
        XCTAssertEqual(DictationSetting.rows(d, speech: true, supportsOnDevice: true, device: "Mac", onMac: true),
                       [.init(key: DictationSetting.headKey, kind: .note, label: "When you tap Speak, this Mac writes the words, and nothing leaves it.", help: "", on: false)], "#723: the Mac's pass never runs there")
        XCTAssertEqual(rows(d, supports: false, onMac: true).map(\.label), ["When you tap Speak, your voice is sent to Apple, which writes the words. This iPad can't recognise speech by itself."], "only Apple's servers: a line")
        DictationPrivacy.setKeepOnDevice(true, d)
        XCTAssertEqual(rows(d, supports: false, onMac: true).map(\.label), ["Where your voice goes when you tap Speak. This iPad can't recognise speech by itself.", "This iPad only", "Apple's servers"])
        XCTAssertEqual(rows(fresh(), speech: false), [], "an app without real dictation draws nothing")
    }

    func testEveryStateHasExactlyOnePickAndNoNegativeLabel() {
        for supports in [true, false] { for onMac in [true, false] { for keep in [true, false] { for mac in [true, false] {
            let d = fresh([DictationRefine.useMacKey: mac, DictationRefine.offeredKey: true])
            DictationPrivacy.setKeepOnDevice(keep, d)
            let r = rows(d, supports: supports, onMac: onMac)
            if r.contains(where: { $0.kind == .choice }) { XCTAssertEqual(picked(r).count, 1, "\(supports) \(onMac) \(keep) \(mac)") }
            for row in r where row.kind == .choice { for w in ["never", "Never", "don't", "Don't", " not ", " off"] { XCTAssertFalse(row.label.contains(w), row.label) } }
        } } } }
    }

    /// Code review of batch 2: with the switch on every segment asks for on-device recognition, so a recognizer that loses
    /// on-device support mid-dictation fails closed instead of falling back to Apple's servers.
    func testSwitchOnMakesEverySegmentRequireOnDevice() {
        XCTAssertTrue(DictationPrivacy.requiresOnDevice(StubRecognizer(supportsOnDeviceRecognition: false), localOnly: true), "fails closed")
        XCTAssertTrue(DictationPrivacy.requiresOnDevice(StubRecognizer(supportsOnDeviceRecognition: true), localOnly: true))
        XCTAssertTrue(DictationPrivacy.requiresOnDevice(StubRecognizer(supportsOnDeviceRecognition: true), localOnly: false), "on-device when it can be")
        XCTAssertFalse(DictationPrivacy.requiresOnDevice(StubRecognizer(supportsOnDeviceRecognition: false), localOnly: false), "off: as today")
    }

    func testWordsNameTheDevice() {
        XCTAssertTrue(DictationPrivacy.refusedWords(device: "iPad").contains("This iPad can't"))
    }
}
