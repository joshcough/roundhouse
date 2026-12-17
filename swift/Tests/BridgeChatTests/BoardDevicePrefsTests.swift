import XCTest
@testable import BridgeChat

/// To-do #1273: the board's device-wide preferences are the app's one copy, handed to every page it loads; a bridge's own
/// are never taken. The board's side: tests/board-prefs.test.mjs.
final class BoardDevicePrefsTests: XCTestCase {
    private func fresh() -> UserDefaults {
        let name = "board-device-prefs-" + UUID().uuidString
        let d = UserDefaults(suiteName: name)!
        addTeardownBlock { d.removePersistentDomain(forName: name) }
        return d
    }

    func testTheMoveTakesTheFirstPagesValuesOnceAndNoBridgeKey() {
        let d = fresh()
        XCTAssertNil(BoardDevicePrefs.values(d))
        XCTAssertTrue(BoardDevicePrefs.script(profile: "app:H", d).contains("\"device\":null"), "no copy yet: the page sends its own")
        XCTAssertTrue(BoardDevicePrefs.handle(["seed": ["textSize": "huge", "lanes": "L", "todoRepo": "r", "token": "t", "bad key": "x", "n": 3]], d))
        XCTAssertEqual(BoardDevicePrefs.values(d), ["textSize": "huge", "lanes": "L"])
        XCTAssertFalse(BoardDevicePrefs.handle(["seed": ["textSize": "small"]], d), "once: the second page does not replace it")
        XCTAssertEqual(BoardDevicePrefs.values(d)?["textSize"], "huge")
    }

    func testAChangeAndARemovalAndWhatIsRefused() {
        let d = fresh()
        BoardDevicePrefs.handle(["seed": [String: String]()], d)
        XCTAssertTrue(BoardDevicePrefs.handle(["key": "dockAuto", "value": "1"], d))
        XCTAssertFalse(BoardDevicePrefs.handle(["key": "dockAuto", "value": "1"], d), "the same value: no change")
        XCTAssertTrue(BoardDevicePrefs.handle(["key": "dockAuto", "value": NSNull()], d))
        XCTAssertEqual(BoardDevicePrefs.values(d), [:])
        for k in ["todoRepo", "planRepo", "jiraList", "token", "draft", "", "a.b", "board.textSize", String(repeating: "a", count: 41)] {
            XCTAssertFalse(BoardDevicePrefs.handle(["key": k, "value": "x"], d), k)
        }
        XCTAssertFalse(BoardDevicePrefs.handle(["key": "lanes", "value": String(repeating: "x", count: BoardDevicePrefs.maxValue + 1)], d), "too long")
        XCTAssertFalse(BoardDevicePrefs.handle("not an object", d))
        for i in 0..<BoardDevicePrefs.maxEntries { BoardDevicePrefs.handle(["key": "k\(i)", "value": "v"], d) }
        XCTAssertFalse(BoardDevicePrefs.handle(["key": "oneMore", "value": "v"], d), "bounded")
        XCTAssertTrue(BoardDevicePrefs.handle(["key": "k0", "value": "w"], d), "a key it has still changes")
    }

    func testTheScriptCarriesTheCopyAndTheProfileAsSafeJavaScript() throws {
        let d = fresh()
        BoardDevicePrefs.handle(["seed": ["textSize": "huge", "lanes": "</script>\u{2028}"]], d)
        let s = BoardDevicePrefs.script(profile: "app:H", d)
        XCTAssertTrue(s.hasPrefix("window.nrPrefs = {")); XCTAssertFalse(s.contains("</script>")); XCTAssertFalse(s.contains("\u{2028}"))
        let json = String(s.dropFirst("window.nrPrefs = ".count).dropLast())
        let o = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.replacingOccurrences(of: "<\\/", with: "</").utf8)) as? [String: Any])
        XCTAssertEqual(o["profile"] as? String, "app:H")
        XCTAssertEqual((o["device"] as? [String: String])?["textSize"], "huge")
        XCTAssertFalse(BoardDevicePrefs.script(profile: nil, d).contains("profile"), "a page whose origin is its bridge's")
    }
}
