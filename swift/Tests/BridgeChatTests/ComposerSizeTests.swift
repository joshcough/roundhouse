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

    /// At accessibility sizes the buttons stop growing and the empty box is two lines, so Send stays on screen.
    func testAccessibilitySizesKeepSendOnScreen() {
        XCTAssertEqual(ComposerSize.buttonCap, .xxxLarge)
        XCTAssertFalse(ComposerSize.buttonCap.isAccessibilitySize)
        XCTAssertEqual(ComposerSize.minLines(.large), 4)
        XCTAssertEqual(ComposerSize.minLines(.xxxLarge), 4)
        XCTAssertEqual(ComposerSize.minLines(.accessibility1), 2)
        XCTAssertEqual(ComposerSize.minLines(.accessibility5), 2)
    }
}
