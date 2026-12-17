import XCTest
import ObjectiveC
import BridgeChat
@testable import RoundhouseChat

/// To-do #316: the test host crashed (EXC_BAD_ACCESS in URL.absoluteString, DictationRefiner.begin → BridgeClient.transcribeOffered)
/// because the test bundle linked its own BridgeChat next to the app's. Every BridgeChat class was then loaded twice, and the
/// app's code read a BridgeClient built from the other copy. One copy, the app's, must be loaded.
@MainActor
final class BridgeChatLinkTests: XCTestCase {
    func testBridgeChatIsLoadedOnceFromTheApp() throws {
        let app = try XCTUnwrap(class_getImageName(ChatAppHost.self).map { String(cString: $0) })
        for (name, cls) in [("BridgeClient", BridgeClient.self as AnyClass), ("DictationRefiner", DictationRefiner.self),
                            ("StubBridge", StubBridge.self)] {
            let image = try XCTUnwrap(class_getImageName(cls).map { String(cString: $0) }, name)
            XCTAssertFalse(image.contains("PackageProduct"), "\(name) comes from a second BridgeChat copy: \(image)")
            if name != "StubBridge" { XCTAssertEqual(image, app, "\(name) is not the app's own copy") }
        }
    }

    /// The relay case: no bridge URL typed and none built in. Speak still probes (an unreachable placeholder) without crashing.
    func testSpeakWithNoBridgeURLProbesWithoutCrashing() async throws {
        let name = "bridgechat-link-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        addTeardownBlock { defaults.removePersistentDomain(forName: name) }
        defaults.set(true, forKey: DictationRefine.useMacKey); defaults.set(true, forKey: DictationRefine.offeredKey)   // the Mac picked (story #240)
        let refiner = DictationRefiner(makeClient: { BridgeClient(config: BridgeConfig.fromDefaults(sessionKey: "t", defaultURL: nil, defaults: defaults)) },
                                       defaults: defaults)
        XCTAssertTrue(refiner.begin(allowed: true), "not known to be refused yet: a clip is recorded")
        try await Task.sleep(for: .seconds(DictationRefine.probeSeconds + 0.5))
        XCTAssertEqual(refiner.phase, .idle)
    }
}
