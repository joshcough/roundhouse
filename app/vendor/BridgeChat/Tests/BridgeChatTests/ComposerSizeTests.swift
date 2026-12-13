import XCTest
@testable import BridgeChat

final class ComposerSizeTests: XCTestCase {
    func testTallIsSixtyPercentOfPanel() {
        XCTAssertEqual(ComposerSize.height(tall: true, panel: 1000), 600)
        XCTAssertEqual(ComposerSize.height(tall: false, panel: 1000), ComposerSize.normalListening)
        XCTAssertEqual(ComposerSize.height(tall: true, panel: 100), 200)
    }

    func testPrefRemembered() {
        let d = UserDefaults(suiteName: "composer-\(UUID().uuidString)")!
        XCTAssertFalse(ComposerSize.isTall(d))
        ComposerSize.setTall(true, d)
        XCTAssertTrue(ComposerSize.isTall(d))
        XCTAssertTrue(d.bool(forKey: "aiComposerTall"))
    }
}
