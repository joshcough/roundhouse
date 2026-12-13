import XCTest
@testable import BridgeChat

/// Keyboard send is opt-in (#1974): an app that never asked keeps Return as a newline (the iPad and iPhone apps).
@MainActor
final class KeyboardSendTests: XCTestCase {
    func testDefaultIsNone() {
        XCTAssertEqual(FakeHost().keyboardSend, .none)
    }

    /// An input method's marked text (Japanese, Chinese, Korean): Return takes the candidate. It never sends and never types
    /// a newline, whichever box has the focus and whichever send key was pressed.
    func testReturnWhileComposingCommitsAndNeverSends() {
        for focused in [true, false] {
            for plain in [true, false] {
                XCTAssertEqual(ReturnKeyAction.of(composing: true, composerFocused: focused, plainReturn: plain), .commit)
            }
        }
    }

    /// Not composing: the composer sends (Return and ⌘Return alike); another text view keeps Return as its newline and
    /// ignores ⌘Return.
    func testSendKeyOutsideComposition() {
        XCTAssertEqual(ReturnKeyAction.of(composing: false, composerFocused: true, plainReturn: true), .send)
        XCTAssertEqual(ReturnKeyAction.of(composing: false, composerFocused: true, plainReturn: false), .send)
        XCTAssertEqual(ReturnKeyAction.of(composing: false, composerFocused: false, plainReturn: true), .newline)
        XCTAssertEqual(ReturnKeyAction.of(composing: false, composerFocused: false, plainReturn: false), .nothing)
    }
}
