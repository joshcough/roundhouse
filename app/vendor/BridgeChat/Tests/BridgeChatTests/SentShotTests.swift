import XCTest
@testable import BridgeChat

/// The user's own sent pictures (#1542): the message names them, the device keeps a capped copy at send time,
/// and a missing copy comes from the bridge by file name.
final class SentShotTests: XCTestCase {
    func testPathsWordsAndNamesOfASentMessage() {
        let t = ShotText.outgoing(text: "look at this", paths: ["/home/j/.roundhouse-bridge/shots/2026-12-03T04-37-52-966Z.jpg", "/m/b.png"])
        XCTAssertEqual(ShotText.paths(t), ["/home/j/.roundhouse-bridge/shots/2026-12-03T04-37-52-966Z.jpg", "/m/b.png"])
        XCTAssertEqual(ShotText.words(t), "look at this")
        XCTAssertEqual(ShotText.paths(t).map(ShotText.name), ["2026-12-03T04-37-52-966Z.jpg", "b.png"])
        let only = ShotText.outgoing(text: "", paths: ["/m/a.png"])
        XCTAssertEqual(ShotText.words(only), "\u{1F4F7}")
        XCTAssertEqual(ShotText.paths("no pictures"), [])
        XCTAssertEqual(ShotText.words("no pictures"), "no pictures")
    }

    func testPutKeepsTheCopyAcrossInstances() throws {
        let dir = tmpDir()
        NoteImageCache(directory: dir, capBytes: 1000).put("a.png", Data([1, 2, 3]))
        XCTAssertEqual(NoteImageCache(directory: dir, capBytes: 1000).cached("a.png"), Data([1, 2, 3]), "a relaunch reads it from disk")
    }

    func testCapDropsTheOldestAndKeepsTheNewest() throws {
        let dir = tmpDir()
        let c = NoteImageCache(directory: dir, capBytes: 250)
        for (i, n) in ["old.png", "mid.png", "new.png"].enumerated() {
            c.put(n, Data(repeating: UInt8(i), count: 100))
            // distinct modification times: the oldest is the one dropped
            try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: Double(1000 + i))], ofItemAtPath: c.file(n).path)
        }
        c.trim()
        let left = try FileManager.default.contentsOfDirectory(atPath: dir.path).sorted()
        XCTAssertEqual(left, [c.file("mid.png").lastPathComponent, c.file("new.png").lastPathComponent].sorted())
        let big = NoteImageCache(directory: tmpDir(), capBytes: 10)
        big.put("huge.png", Data(repeating: 9, count: 100))
        XCTAssertEqual(big.cached("huge.png")?.count, 100, "the newest stays even past the cap")
    }

    func testAMissingCopyComesFromTheFetchOnceThenStays() async throws {
        let dir = tmpDir()
        let c = NoteImageCache(directory: dir, capBytes: 1000)
        let d = try await c.data("gone.png") { Data([7]) }
        XCTAssertEqual(d, Data([7]))
        let again = try await c.data("gone.png") { XCTFail("fetched twice"); return Data() }
        XCTAssertEqual(again, Data([7]))
    }

    @MainActor func testSendingAPictureKeepsItsCopyUnderItsMacFileName() async throws {
        let dir = tmpDir()
        let keep = NoteImageCache(directory: dir, capBytes: 1_000_000)
        let t = FakeTransport { _, n in (200, ["{\"path\":\"/Users/j/shots/\(n).png\"}"]) }
        let cfg = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "k")
        let a = Attachments(makeClient: { BridgeClient(config: cfg, transport: t) }, keep: keep)
        let png = try XCTUnwrap(ImagePrep.thumbnail(Self.onePixelPNG, side: 8))   // a small JPEG: kept byte for byte
        await a.add([png])
        XCTAssertEqual(a.paths, ["/Users/j/shots/0.png"])
        XCTAssertEqual(NoteImageCache(directory: dir).cached("0.png"), png)
    }

    static let onePixelPNG = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==")!
}
