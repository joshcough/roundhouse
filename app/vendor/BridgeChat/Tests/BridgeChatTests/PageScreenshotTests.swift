import XCTest
@testable import BridgeChat

/// Story #512, phase 1: the device's screenshot buttons, pressed in the app.
final class PageScreenshotTests: XCTestCase {
    func testTakenOnlyInFrontWithNothingNativeOverThePage() {
        XCTAssertTrue(PageScreenshot.takes(inFront: true, covered: false))
        XCTAssertFalse(PageScreenshot.takes(inFront: false, covered: false))
        XCTAssertFalse(PageScreenshot.takes(inFront: true, covered: true), "the pairing camera or Allow / Deny is up")
    }

    func testTheScriptIsOneScreenshotEvent() throws {
        let jpg = Data([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3])
        let js = try XCTUnwrap(PageScreenshot.script(jpg))
        let head = "window.dispatchEvent(new CustomEvent(\"nr-native\", {detail: ", tail = "}));"
        XCTAssertTrue(js.hasPrefix(head) && js.hasSuffix(tail), js)
        let detail = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(js.dropFirst(head.count).dropLast(tail.count).utf8)) as? [String: String])
        XCTAssertEqual(detail, ["kind": "screenshot", "mime": "image/jpeg", "base64": jpg.base64EncodedString()])
        XCTAssertTrue(try XCTUnwrap(PageScreenshot.script(Data([0x89, 0x50, 0x4E, 0x47, 9]))).contains("image/png"))
    }

    func testAnythingElseIsNoEvent() {
        XCTAssertNil(PageScreenshot.script(Data()))
        XCTAssertNil(PageScreenshot.script(Data("not a picture".utf8)))
    }

    /// Phase 3: the camera button's answer. Its own kind, so an older board (which knows attach and screenshot) leaves it alone.
    func testTheCameraButtonsAnswer() throws {
        func detail(_ js: String) throws -> [String: Any] {
            let head = "window.dispatchEvent(new CustomEvent(\"nr-native\", {detail: ", tail = "}));"
            XCTAssertTrue(js.hasPrefix(head) && js.hasSuffix(tail), js)
            return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(js.dropFirst(head.count).dropLast(tail.count).utf8)) as? [String: Any])
        }
        let jpg = Data([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3])
        let d = try detail(PageScreenshot.captureScript(jpg))
        XCTAssertEqual(d["kind"] as? String, "capture")
        XCTAssertEqual(d["picture"] as? [String: String], ["mime": "image/jpeg", "base64": jpg.base64EncodedString()])
        for none in [nil, Data(), Data("not a picture".utf8)] {
            let d = try detail(PageScreenshot.captureScript(none))
            XCTAssertEqual(d["kind"] as? String, "capture")
            XCTAssertTrue(d["picture"] is NSNull, "no picture is said, never a wrong one")
        }
    }
}
