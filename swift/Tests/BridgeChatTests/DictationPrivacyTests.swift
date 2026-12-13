import XCTest
@testable import BridgeChat

/// Work-ready plan B6: "Dictation never leaves this device", with a stub recognizer (no Speech framework here).
final class DictationPrivacyTests: XCTestCase {
    struct StubRecognizer: OnDeviceRecognizing { var supportsOnDeviceRecognition: Bool }

    func testSwitchOnRefusesARecognizerThatNeedsAppleServers() {
        let why = DictationPrivacy.refusal(StubRecognizer(supportsOnDeviceRecognition: false), localOnly: true, device: "Mac")
        XCTAssertEqual(why, "On-device dictation isn't available on this Mac. Turn on Whisper on the bridge, or allow Apple's servers in Settings.")
    }

    func testOnDeviceRecognizerStartsAsBeforeEitherWay() {
        XCTAssertNil(DictationPrivacy.refusal(StubRecognizer(supportsOnDeviceRecognition: true), localOnly: true))
        XCTAssertNil(DictationPrivacy.refusal(StubRecognizer(supportsOnDeviceRecognition: true), localOnly: false))
    }

    func testSwitchOffAllowsServerRecognitionAsToday() {
        XCTAssertNil(DictationPrivacy.refusal(StubRecognizer(supportsOnDeviceRecognition: false), localOnly: false))
    }

    func testNeverSetFollowsTheDeviceAndWhatHeSetWins() {
        let d = UserDefaults(suiteName: "DictationPrivacyTests")!
        d.removePersistentDomain(forName: "DictationPrivacyTests")
        XCTAssertTrue(DictationPrivacy.localOnly(d, supportsOnDevice: true), "on where the recognizer works on-device")
        XCTAssertFalse(DictationPrivacy.localOnly(d, supportsOnDevice: false), "off where it cannot")
        d.set(false, forKey: DictationPrivacy.localOnlyKey)
        XCTAssertFalse(DictationPrivacy.localOnly(d, supportsOnDevice: true))
        d.set(true, forKey: DictationPrivacy.localOnlyKey)
        XCTAssertTrue(DictationPrivacy.localOnly(d, supportsOnDevice: false))
        d.removePersistentDomain(forName: "DictationPrivacyTests")
    }

    /// Code review of batch 2: the home iPad or iPhone whose recognizer cannot work on-device keeps its Speak button until he
    /// turns the switch on; one that can gets the switch on and starts as before.
    func testTheDefaultNeverBreaksSpeakOnADeviceWithoutOnDeviceRecognition() {
        let d = UserDefaults(suiteName: "DictationPrivacyTests2")!
        d.removePersistentDomain(forName: "DictationPrivacyTests2")
        let server = StubRecognizer(supportsOnDeviceRecognition: false), local = StubRecognizer(supportsOnDeviceRecognition: true)
        XCTAssertNil(DictationPrivacy.refusal(server, localOnly: DictationPrivacy.localOnly(d, supportsOnDevice: server.supportsOnDeviceRecognition)), "starts")
        XCTAssertFalse(DictationPrivacy.requiresOnDevice(server, localOnly: DictationPrivacy.localOnly(d, supportsOnDevice: false)), "Apple's servers, as before")
        XCTAssertNil(DictationPrivacy.refusal(local, localOnly: DictationPrivacy.localOnly(d, supportsOnDevice: local.supportsOnDeviceRecognition)))
        XCTAssertTrue(DictationPrivacy.requiresOnDevice(local, localOnly: DictationPrivacy.localOnly(d, supportsOnDevice: true)))
        d.set(true, forKey: DictationPrivacy.localOnlyKey)
        XCTAssertNotNil(DictationPrivacy.refusal(server, localOnly: DictationPrivacy.localOnly(d, supportsOnDevice: false)), "turned on by hand: refused, as asked")
        d.removePersistentDomain(forName: "DictationPrivacyTests2")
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
        XCTAssertTrue(DictationPrivacy.refusedWords(device: "iPad").contains("on this iPad."))
    }
}
