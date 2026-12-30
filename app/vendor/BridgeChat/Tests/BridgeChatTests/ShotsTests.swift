import XCTest
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
@testable import BridgeChat

private func fixture(_ name: String) -> JSONValue {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
    let data = try! Data(contentsOf: root.appendingPathComponent("tests/fixtures/parity/\(name)"))
    return try! JSONDecoder().decode(JSONValue.self, from: data)
}

private func png(_ w: Int, _ h: Int) -> Data {
    let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    ctx.setFillColor(CGColor(red: 0.2, green: 0.5, blue: 0.8, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
    let out = NSMutableData()
    let d = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(d, ctx.makeImage()!, nil)
    CGImageDestinationFinalize(d)
    return out as Data
}

private func size(of data: Data) -> (Int, Int) {
    let s = CGImageSourceCreateWithData(data as CFData, nil)!
    let p = CGImageSourceCopyPropertiesAtIndex(s, 0, nil) as! [CFString: Any]
    return (p[kCGImagePropertyPixelWidth] as! Int, p[kCGImagePropertyPixelHeight] as! Int)
}

private func crc32(_ bytes: [UInt8]) -> UInt32 {
    var c: UInt32 = 0xFFFFFFFF
    for b in bytes {
        c ^= UInt32(b)
        for _ in 0..<8 { c = (c & 1) != 0 ? (c >> 1) ^ 0xEDB88320 : c >> 1 }
    }
    return ~c
}

/// A valid PNG with a big ancillary text chunk spliced in before IEND.
private func paddedPNG(bytes: Int) -> Data {
    var d = png(1, 1)
    let iend = d.count - 12
    var chunk = Data()
    func be(_ v: UInt32) -> [UInt8] { [UInt8(v >> 24), UInt8((v >> 16) & 255), UInt8((v >> 8) & 255), UInt8(v & 255)] }
    let body = [UInt8]("tEXt".utf8) + [UInt8]("pad\0".utf8) + [UInt8](repeating: 0x61, count: bytes)
    chunk.append(contentsOf: be(UInt32(body.count - 4)) + body + be(crc32(body)))
    d.insert(contentsOf: chunk, at: iend)
    return d
}

final class ShotsTests: XCTestCase {
    // MARK: wording (shared fixtures)

    func testOutgoingFixtures() {
        for c in fixture("shots.json")["outgoing"]!.array! {
            let paths = c["paths"]!.array!.map { $0.string! }
            XCTAssertEqual(ShotText.outgoing(text: c["text"]!.string!, paths: paths), c["expected"]!.string!)
        }
    }

    func testDisplayFixtures() {
        for c in fixture("shots.json")["display"]!.array! {
            XCTAssertEqual(ShotText.display(c["input"]!.string!), c["expected"]!.string!)
        }
    }

    /// Story #512: "(shot from: …)" is never part of his words; the board reads the same cases (CaptureSpec).
    func testWordsFixtures() {
        for c in fixture("shots.json")["words"]!.array! {
            XCTAssertEqual(ShotText.words(c["input"]!.string!), c["app"]!.string!)
        }
    }

    func testClockFixtures() {
        let f = fixture("shots.json")["clock"]!
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: f["tz"]!.string!)!
        let now = Date(timeIntervalSince1970: f["now"]!.double! / 1000)
        for c in f["cases"]!.array! {
            XCTAssertEqual(ClockText.hm(c["t"]!.double!, now: now, calendar: cal), c["expected"]!.string!)
        }
        XCTAssertEqual(ClockText.hm(nil, now: now, calendar: cal), "")
    }

    /// Recent list lines: clock first, equal consecutive texts collapse to a range, and an entry without a time shows no age.
    func testClockedRecentLines() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        let base = 1_700_000_000_000.0   // 2023-11-14 22:13:20 UTC
        let now = Date(timeIntervalSince1970: base / 1000 + 30)
        let recent = [StatusNow(text: "reading", t: base - 360_000), StatusNow(text: "reading", t: base),
                      StatusNow(text: "no clock", t: nil)]
        XCTAssertEqual(StatusText.clockedRecentLines(recent, at: now, calendar: cal),
                       ["no clock", "22:07\u{2013}22:13 \u{00B7} 30s ago \u{2014} reading"])
        XCTAssertEqual(ClockText.hm(base - 86_400_000 * 3, now: now, calendar: cal), "Nov 11 22:13 \u{00B7} ")   // cached formatter, twice
        XCTAssertEqual(ClockText.hm(base - 86_400_000 * 3, now: now, calendar: cal), "Nov 11 22:13 \u{00B7} ")
    }

    // MARK: routes

    private func client(_ script: @escaping (URLRequest, Int) -> FakeTransport.Reply) -> (BridgeClient, FakeTransport) {
        let t = FakeTransport(script)
        return (BridgeClient(config: cfg, transport: t), t)
    }

    func testUploadShotSendsRawBytesWithImageContentType() async throws {
        let (c, t) = client { _, _ in (200, ["{\"path\":\"/Users/j/shots/1.png\"}"]) }
        let bytes = Data([0x89, 0x50, 0x4E, 0x47, 1, 2, 3])
        let path = try await c.uploadShot(bytes, mime: "image/png")
        XCTAssertEqual(path, "/Users/j/shots/1.png")
        let r = t.requests[0]
        XCTAssertEqual(r.httpMethod, "POST")
        XCTAssertEqual(r.url?.path, "/claude/v1/shot")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Content-Type"), "image/png")
        XCTAssertEqual(r.value(forHTTPHeaderField: "x-nr-song"), "app-a")
        XCTAssertEqual(r.httpBody, bytes)
        XCTAssertEqual(r.timeoutInterval, 60)
    }

    func testUploadShotErrorsCarryTheBridgesWords() async {
        let (c, _) = client { _, _ in (413, ["{\"error\":{\"message\":\"screenshot too big\"}}"]) }
        do { _ = try await c.uploadShot(Data([1]), mime: "image/jpeg"); XCTFail("should throw") }
        catch { XCTAssertEqual(error as? BridgeError, .http(413, "screenshot too big")) }
    }

    func testControlRoutesBuildTheRightRequests() async throws {
        let (c, t) = client { r, _ in
            switch r.url!.path {
            case "/claude/v1/status": return (200, ["{\"now\":{\"text\":\"idle\",\"t\":5},\"terminal\":true,\"deployInMs\":1}"])
            case "/claude/v1/inbox": return (200, ["{\"last\":7,\"notes\":[{\"id\":7,\"text\":\"hi\",\"t\":1,\"from\":\"terminal\"}]}"])
            case "/claude/v1/terminal": return (200, ["{\"id\":3,\"t\":1,\"text\":\"x\",\"now\":{\"text\":\"building\",\"t\":2}}"])
            case "/claude/v1/sessions/app-a": return (200, ["{\"turns\":0,\"tokens\":0,\"cost\":0,\"lastCompact\":null}"])
            case "/claude/v1/sessions/app-a/compact": return (200, ["{\"turnsBefore\":41,\"turnsAfter\":1,\"tokensBefore\":80000,\"tokensAfter\":6000}"])
            default: return (200, ["{}"])
            }
        }
        let s = try await c.status()
        XCTAssertEqual(s.now?.text, "idle"); XCTAssertTrue(s.terminal); XCTAssertFalse(s.terminalLive); XCTAssertTrue(s.recent.isEmpty)
        let i = try await c.inbox(since: 4)
        XCTAssertEqual(i.last, 7); XCTAssertEqual(i.notes.first?.from, "terminal")
        let p = try await c.postTerminal("hello")
        XCTAssertEqual(p.id, 3); XCTAssertEqual(p.now?.text, "building")
        let u = try await c.session("app-a")
        XCTAssertEqual(u, try JSONDecoder().decode(SessionUsage.self, from: Data("{}".utf8)))
        let r = try await c.compact("app-a", model: nil)
        XCTAssertEqual(r.turnsBefore, 41)
        _ = try await c.compact("app-a", model: "opus")
        await c.appState(composing: true, mic: false)
        await c.deleteSession("app-a")

        let reqs = t.requests
        XCTAssertEqual(reqs[1].url?.query, "since=4&app=chat")
        XCTAssertEqual(reqs[2].httpBody.flatMap { String(data: $0, encoding: .utf8) }, "{\"app\":\"chat\",\"text\":\"hello\"}")
        XCTAssertEqual(reqs[2].timeoutInterval, 15)
        XCTAssertEqual(reqs[3].httpMethod, "GET")
        XCTAssertEqual(reqs[4].httpBody.flatMap { String(data: $0, encoding: .utf8) }, "{}")   // no model key, never null
        XCTAssertEqual(reqs[4].timeoutInterval, 200)
        XCTAssertEqual(reqs[5].httpBody.flatMap { String(data: $0, encoding: .utf8) }, "{\"model\":\"opus\"}")
        XCTAssertEqual(reqs[6].url?.path, "/claude/v1/app-state")
        XCTAssertEqual(JSONValue.parse(String(data: reqs[6].httpBody!, encoding: .utf8)!), .object(["composing": .bool(true), "mic": .bool(false)]))
        XCTAssertEqual(reqs[7].httpMethod, "DELETE")
        for r in reqs { XCTAssertEqual(r.value(forHTTPHeaderField: "x-nr-song"), "app-a") }
        for r in reqs.dropFirst(0).prefix(2) { XCTAssertEqual(r.timeoutInterval, 8) }
    }

    func testAnAppIdTagsEveryAppScopedRequest() async throws {
        var cfg2 = cfg; cfg2.appId = "guitar"
        let t = FakeTransport { _, _ in (200, ["{\"last\":0,\"notes\":[]}"]) }
        let c = BridgeClient(config: cfg2, transport: t)
        _ = try await c.inbox(since: 2)
        _ = try? await c.status()
        _ = try? await c.postTerminal("hi")
        XCTAssertEqual(t.requests[0].url?.query, "since=2&app=guitar")
        XCTAssertEqual(t.requests[1].url?.query, "app=guitar")
        XCTAssertEqual(t.requests[2].httpBody.flatMap { String(data: $0, encoding: .utf8) }, "{\"app\":\"guitar\",\"text\":\"hi\"}")
        for r in t.requests { XCTAssertEqual(r.value(forHTTPHeaderField: "x-nr-app"), "guitar") }
    }

    func testNotFoundSurfacesAs404() async {
        let (c, _) = client { _, _ in (404, ["{}"]) }
        do { _ = try await c.status(); XCTFail("should throw") }
        catch { XCTAssertEqual(error as? BridgeError, .http(404, nil)) }
    }

    // MARK: picture prep

    func testSmallPNGKeptByteForByte() throws {
        let d = png(100, 100)
        let r = try ImagePrep.prepare(d)
        XCTAssertEqual(r.data, d); XCTAssertEqual(r.mime, "image/png")
    }

    func testBigPNGBecomesJPEGAtMaxSide() throws {
        let r = try ImagePrep.prepare(png(4000, 3000))
        XCTAssertEqual(r.mime, "image/jpeg")
        let (w, h) = size(of: r.data)
        XCTAssertEqual(max(w, h), 2752)
        XCTAssertEqual(min(w, h), 2064)
    }

    func testHeavySmallPNGBecomesJPEG() throws {
        let d = paddedPNG(bytes: 2_200_000)
        XCTAssertGreaterThan(d.count, ImagePrep.keepBytes)
        let r = try ImagePrep.prepare(d)
        XCTAssertEqual(r.mime, "image/jpeg")
        XCTAssertLessThan(r.data.count, ImagePrep.keepBytes)
    }

    func testHEICBecomesJPEG() throws {
        guard let types = CGImageDestinationCopyTypeIdentifiers() as? [String], types.contains("public.heic") else {
            throw XCTSkip("ImageIO cannot write HEIC here")
        }
        let src = CGImageSourceCreateWithData(png(300, 200) as CFData, nil)!
        let out = NSMutableData()
        let d = CGImageDestinationCreateWithData(out, "public.heic" as CFString, 1, nil)!
        CGImageDestinationAddImageFromSource(d, src, 0, nil)
        guard CGImageDestinationFinalize(d) else { throw XCTSkip("HEIC encode unavailable") }
        let r = try ImagePrep.prepare(out as Data)
        XCTAssertEqual(r.mime, "image/jpeg")
        XCTAssertEqual(size(of: r.data).0, 300)
    }

    func testGarbageThrows() {
        XCTAssertThrowsError(try ImagePrep.prepare(Data([1, 2, 3, 4])))
    }

    // MARK: pending list

    @MainActor func testAttachmentsUploadAndCapAtTwenty() async {
        let t = FakeTransport { _, n in (200, ["{\"path\":\"/m/\(n).png\"}"]) }
        let a = Attachments(makeClient: { BridgeClient(config: cfg, transport: t) }, keep: nil)
        await a.add([png(10, 10), png(10, 10), png(10, 10)])
        XCTAssertEqual(a.paths, ["/m/0.png", "/m/1.png", "/m/2.png"])
        XCTAssertNotNil(a.shots[0].thumbnail)
        XCTAssertEqual(a.outgoing("hi"), "hi\n(screenshot: /m/0.png)\n(screenshot: /m/1.png)\n(screenshot: /m/2.png)")
        await a.add((0..<18).map { _ in png(10, 10) })
        XCTAssertEqual(a.shots.count, 20)
        XCTAssertEqual(t.requests.count, 20)
        XCTAssertEqual(a.notice, "Added only the first 17: a message takes at most 20 pictures. Send the rest in another message.")
        await a.add([png(10, 10)])
        XCTAssertEqual(a.notice, "This message is full: it takes at most 20 pictures. Send the rest in another message.")
        XCTAssertEqual(ShotText.tooMany(1), "Added only the first one: a message takes at most 20 pictures. Send the rest in another message.")
        a.clear()
        XCTAssertTrue(a.shots.isEmpty)
    }

    @MainActor func testAddFilesReadsWhatItCanAndKeepsTheFailureNotice() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("shots-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let good = dir.appendingPathComponent("a.png"); try png(10, 10).write(to: good)
        let t = FakeTransport { _, n in (200, ["{\"path\":\"/m/\(n).png\"}"]) }
        let a = Attachments(makeClient: { BridgeClient(config: cfg, transport: t) }, keep: nil)
        await a.addFiles([good, dir.appendingPathComponent("missing.png")])
        XCTAssertEqual(a.paths, ["/m/0.png"])
        XCTAssertEqual(a.notice, "\u{1F4F7} couldn't read that file")   // add's all-fit path must not erase it
    }

    @MainActor func testAttachmentsFailureGoesToNoticeNotDialog() async {
        let t = FakeTransport { _, _ in (400, ["{\"error\":{\"message\":\"not a PNG or JPEG\"}}"]) }
        let a = Attachments(makeClient: { BridgeClient(config: cfg, transport: t) }, keep: nil)
        await a.add([png(10, 10)])
        XCTAssertTrue(a.shots.isEmpty)
        XCTAssertEqual(a.uploading, 0)
        XCTAssertEqual(a.notice, "\u{1F4F7} not attached \u{2014} Your Mac could not do that: not a PNG or JPEG")
        await a.add([Data([1, 2, 3])])
        XCTAssertEqual(a.notice, "\u{1F4F7} couldn't read that picture")
    }
}
