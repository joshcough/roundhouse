import XCTest
@testable import BridgeChat

/// Pictures on the AI's notes (#1442): the note decodes them, the chat record keeps them (and old files without), the cache
/// fetches once and serves from the device after.
@MainActor
final class NoteImageTests: XCTestCase {
    func testInboxNoteDecodesImagesAndOlderNotesWithout() throws {
        let box = try JSONDecoder().decode(Inbox.self, from: Data(#"{"last":3,"notes":[{"id":3,"text":"TEST image","images":[{"id":"img_abc123","w":1024,"h":512}]},{"id":2,"text":"plain"}]}"#.utf8))
        XCTAssertEqual(box.notes[0].images, [NoteImage(id: "img_abc123", w: 1024, h: 512)])
        XCTAssertEqual(box.notes[0].images?.first?.aspect, 2)
        XCTAssertNil(box.notes[1].images)
    }

    func testTerminalChatKeepsTheImagesOnTheNoteAndTheyPersist() throws {
        let dir = tmpDir()
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "k")
        let tc = TerminalChat(host: FakeHost(), sessionKey: "k", store: ChatStore(directory: dir, sessionKey: "k-terminal")) { BridgeClient(config: c) }
        tc.addNotes([InboxNote(id: 1, text: "", from: "terminal", images: [NoteImage(id: "img_x00001", w: 10, h: 10)]),
                     InboxNote(id: 2, text: "words only", from: "terminal")])
        XCTAssertEqual(tc.messages.map(\.images), [[NoteImage(id: "img_x00001", w: 10, h: 10)], nil])
        let reread = ChatStore(directory: dir, sessionKey: "k-terminal")
        XCTAssertEqual(reread.messages.first?.images?.first?.id, "img_x00001")
    }

    /// The full-screen view's swipe between a message's pictures (#1652).
    func testASwipeTurnsOnePageAndStopsAtTheEnds() {
        let w: CGFloat = 400
        XCTAssertEqual(NotePager.next(index: 0, count: 3, moved: -150, fling: -150, width: w), 1, "a long swipe left: the next picture")
        XCTAssertEqual(NotePager.next(index: 1, count: 3, moved: 150, fling: 150, width: w), 0, "a long swipe right: the one before")
        XCTAssertEqual(NotePager.next(index: 1, count: 3, moved: -40, fling: -300, width: w), 2, "a quick flick turns the page")
        XCTAssertEqual(NotePager.next(index: 1, count: 3, moved: -40, fling: -60, width: w), 1, "a small nudge stays")
        XCTAssertEqual(NotePager.next(index: 2, count: 3, moved: -300, fling: -900, width: w), 2, "nothing after the last")
        XCTAssertEqual(NotePager.next(index: 0, count: 3, moved: 300, fling: 900, width: w), 0, "nothing before the first")
        XCTAssertEqual(NotePager.next(index: 0, count: 1, moved: -300, fling: -900, width: w), 0, "one picture never pages")
        XCTAssertEqual(NotePager.follow(index: 1, count: 3, moved: -90), -90, "between pictures the strip follows the finger")
        XCTAssertEqual(NotePager.follow(index: 0, count: 3, moved: 90), 30, "past the first it resists")
        XCTAssertEqual(NotePager.follow(index: 0, count: 1, moved: -90), 0, "one picture does not slide")
    }

    /// To-do #3412: zooming in on one part of a picture, then another.
    func testZoomKeepsThePointUnderTheFingersAndStopsAtThePicturesEdge() {
        for dots in [CGSize(width: 1072, height: 1884), CGSize(width: 2176, height: 1910), CGSize(width: 32, height: 32)] {
            let box = PicZoom.Box(dots: dots, in: CGSize(width: 1376, height: 964))
            for (fx, fy) in [(0.0, 0.0), (-0.5, -0.5), (0.3, 0.5)] as [(CGFloat, CGFloat)] {
                let p = CGPoint(x: fx * box.width, y: fy * box.height)
                var z = PicZoom()
                for _ in 0..<5 { z = z.zoomed(by: 1.3, at: p, box: box) }
                XCTAssertEqual((p.x - z.offset.width) / z.scale, p.x, accuracy: 0.01)
                XCTAssertEqual((p.y - z.offset.height) / z.scale, p.y, accuracy: 0.01)
            }
            let far = PicZoom(scale: 3).panned(by: CGSize(width: 1e5, height: -1e5), box: box)
            XCTAssertEqual(far.offset.width, box.width, accuracy: 0.01)
            XCTAssertEqual(far.offset.height, -box.height, accuracy: 0.01)
            XCTAssertEqual(PicZoom().panned(by: CGSize(width: 40, height: 40), box: box), PicZoom())
            XCTAssertGreaterThanOrEqual(PicZoom.largest(box), 5)
        }
        let box = PicZoom.Box(dots: CGSize(width: 1072, height: 1884), in: CGSize(width: 359, height: 692))
        XCTAssertEqual(PicZoom.largest(box) * box.width / 1072, 8, accuracy: 0.001, "a dot of the picture is 8 points at the largest")
        XCTAssertEqual(PicZoom().stepped(in: true, box: box).stepped(in: false, box: box), PicZoom())
    }

    func testDrawnPicturesAreToldFromPhotos() throws {
        func image(_ f: (Int, Int) -> (UInt8, UInt8, UInt8)) throws -> CGImage {
            var d = [UInt8](); for y in 0..<200 { for x in 0..<200 { let c = f(x, y); d += [c.0, c.1, c.2, 255] } }
            let p = try XCTUnwrap(CGDataProvider(data: Data(d) as CFData)), s = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
            return try XCTUnwrap(CGImage(width: 200, height: 200, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: 800, space: s,
                                         bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: p, decode: nil, shouldInterpolate: false, intent: .defaultIntent))
        }
        XCTAssertTrue(PicZoom.isDrawn(try image { x, y in (x / 4 + y / 4) % 2 == 0 ? (200, 40, 40) : (20, 30, 60) }))
        XCTAssertFalse(PicZoom.isDrawn(try image { x, y in (UInt8(x + (x * 7 + y * 3) % 11), UInt8(y), 90) }))
    }

    func testOldChatFilesDecodeWithoutImages() throws {
        let m = try JSONDecoder().decode(ChatMessage.self, from: Data(#"{"id":"a","role":"note","text":"hi","at":0}"#.utf8))
        XCTAssertNil(m.images)
    }

    func testCacheFetchesOnceThenServesFromTheDevice() async throws {
        let dir = tmpDir()
        let cache = NoteImageCache(directory: dir)
        let calls = Counter()
        let bytes = Data([1, 2, 3])
        let a = try await cache.data("img_one0001") { await calls.bump(); return bytes }
        let b = try await cache.data("img_one0001") { await calls.bump(); return Data() }
        XCTAssertEqual(a, bytes); XCTAssertEqual(b, bytes)
        let n = await calls.n
        XCTAssertEqual(n, 1)
        XCTAssertEqual(NoteImageCache(directory: dir).cached("img_one0001"), bytes, "kept on disk for the next launch")
    }
}

private actor Counter { var n = 0; func bump() { n += 1 } }
