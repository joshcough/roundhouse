import XCTest
@testable import RoundhouseChat

/// The bundled web board (native shell step 2, "How the board gets into the app"): the app carries every file the scheme
/// handler serves (bridge/board.mjs BOARD_FILES), stamped, and board.js is the build that stamp names.
final class BoardBundleTests: XCTestCase {
    func testTheBundleHasEveryServedFile() throws {
        let folder = try XCTUnwrap(BoardShell.folder, "the app bundle has a Board folder")
        XCTAssertEqual(Set(BoardShell.files.keys), ["/board/", "/board/index.html", "/board/board.js", "/board/board.css",
                                                   "/board/icon.png", "/board/apple-touch-icon.png", "/board/notify.js"])
        for (path, entry) in BoardShell.files {
            let data = try Data(contentsOf: folder.appendingPathComponent(entry.file))
            XCTAssertFalse(data.isEmpty, path)
        }
    }

    func testBoardJsCarriesItsStamp() throws {
        let folder = try XCTUnwrap(BoardShell.folder)
        let stamp = try String(contentsOf: folder.appendingPathComponent("SOURCE"), encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        XCTAssertNotNil(stamp.wholeMatch(of: /[0-9a-f]{16}/), "SOURCE is 16 hex: \(stamp)")
        let js = try String(contentsOf: folder.appendingPathComponent("board.js"), encoding: .utf8)
        XCTAssertTrue(js.contains("nr-board-build:\(stamp)"))
        // vendored with BridgeChat from one Roundhouse commit (D4): "content <sha256>", the date, "from <commit>" (bridgechat-sync.sh)
        let v = try String(contentsOf: folder.appendingPathComponent("VERSION"), encoding: .utf8).split(separator: "\n").map(String.init)
        XCTAssertNotNil(v.first?.wholeMatch(of: /content [0-9a-f]{64}/), "VERSION line 1: \(v)")
        XCTAssertTrue(v.contains { $0.wholeMatch(of: /from [0-9a-f]{40}/) != nil }, "VERSION names its commit: \(v)")
    }
}
