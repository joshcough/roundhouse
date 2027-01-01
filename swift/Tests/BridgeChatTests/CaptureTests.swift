import XCTest
import CoreGraphics
import ImageIO
@testable import BridgeChat
import BridgeChatTestSupport

/// Story #512 AC6: the camera button of the apps with native screens (CaptureToChat), against the stub bridge.
@MainActor
final class CaptureTests: XCTestCase {
    private final class Host: ChatHost {
        var systemPrompt = "SYS"
        var bridgeDefaultURL: String? { nil }
        func context() -> String { "" }
        var tools: [ToolSpec] { [] }
        func run(_ call: ToolCall) async -> ToolResult { .result("") }
        var appName = "Test App"
        var appId = "tuner"
        var singleAI = true
        var terminalTab = true
        var from: String? = "Song editor, bar 12"
        var captureFrom: (() -> String)? { from.map { f in { f } } }
    }

    private var stub: StubBridge!
    override func setUp() async throws { stub = StubBridge(); try stub.start() }
    override func tearDown() async throws { stub.stop() }

    private func model(_ host: Host? = nil, url: String? = nil) -> AIWindowModel {
        let name = "capture-" + UUID().uuidString
        let u = URL(string: url ?? stub.url)!
        return AIWindowModel(host: host ?? Host(), sessionKey: "k", config: { BridgeConfig(baseURL: u, sessionKey: "k") },
                             directory: FileManager.default.temporaryDirectory.appendingPathComponent(name), defaults: UserDefaults(suiteName: name)!)
    }
    private var picture: ScreenPicture { ScreenPicture(data: Self.jpeg(40, 30), width: 834, height: 1194) }

    private static func jpeg(_ w: Int, _ h: Int) -> Data {
        let c = context(w, h)
        c.setFillColor(CGColor(red: 0.2, green: 0.5, blue: 0.8, alpha: 1)); c.fill(CGRect(x: 0, y: 0, width: w, height: h))
        let out = NSMutableData(), d = CGImageDestinationCreateWithData(out, "public.jpeg" as CFString, 1, nil)!
        CGImageDestinationAddImage(d, c.makeImage()!, nil); CGImageDestinationFinalize(d)
        return out as Data
    }
    private static func context(_ w: Int, _ h: Int) -> CGContext {
        CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    }
    private func fixture(_ key: String) -> [JSONValue] {
        var root = URL(fileURLWithPath: #filePath); for _ in 0..<4 { root.deleteLastPathComponent() }
        let d = try! Data(contentsOf: root.appendingPathComponent("tests/fixtures/parity/shots.json"))
        return try! JSONDecoder().decode(JSONValue.self, from: d)[key]!.array!
    }
    private var sent: [String] {
        stub.requests(method: "POST", pathPrefix: "/v1/terminal").filter { $0.path == "/v1/terminal" }.compactMap { JSONValue.parse($0.body)?["text"]?.string }
    }
    private var uploads: Int { stub.requests(method: "POST", pathPrefix: "/v1/shot").count }

    /// Until the send is over: sent, or not and why.
    private func settled(_ c: CaptureToChat) async {
        for _ in 0..<200 where c.busy { try? await Task.sleep(nanoseconds: 50_000_000) }
    }

    func testTheLineAndTheMessageAreTheBoards() {
        for c in fixture("shotFrom") {
            XCTAssertEqual(CaptureWords.shotFrom(c["place"]!.string!, width: Int(c["w"]!.double!), height: Int(c["h"]!.double!), text: c["text"]?.string), c["expected"]!.string!)
        }
        for c in fixture("captured") {
            XCTAssertEqual(ShotText.outgoing(text: CaptureWords.message(note: c["note"]!.string!, from: c["from"]!.string!), paths: [c["path"]!.string!]), c["expected"]!.string!)
        }
        XCTAssertNil(CaptureWords.textSize(.large), "the default is not said")
        XCTAssertEqual(CaptureWords.textSize(.xxLarge), "XXL")
    }

    /// One tap, one Send: one upload and one message to Claude's chat, with the place; the message box, its tab and its draft are as they were.
    func testOneUploadOneMessageAndTheBoxIsNotTouched() async {
        let m = model()
        m.selectTab(.ask); m.draft = "half a thought"
        let ref = ReplyRef(kind: "note", id: 4, snippet: "x"); m.replyingTo = ref
        m.capture.open(picture, text: "XXL")
        XCTAssertTrue(m.capture.isOpen)
        XCTAssertEqual(uploads, 0, "nothing leaves the device before Send")
        XCTAssertEqual(m.capture.shot?.place, "Song editor, bar 12")
        m.capture.note = " the last bar is cut off "
        m.capture.send(); m.capture.send()   // a double tap sends one
        await settled(m.capture)
        XCTAssertEqual(m.capture.phase, .sent)
        XCTAssertEqual(uploads, 1)
        XCTAssertEqual(sent.count, 1)
        XCTAssertTrue(sent.first?.hasSuffix("[Test App] the last bar is cut off\n(shot from: Song editor, bar 12; 834 by 1194, text XXL)\n(screenshot: /tmp/2026-12-11T10-20-30-123Z.png)") ?? false, "\(sent)")
        XCTAssertEqual(m.terminal.messages.last(where: { $0.role == .user }).map { ShotText.words($0.text) }, "the last bar is cut off", "it is in the chat, without the line")
        XCTAssertEqual(m.draft, "half a thought"); XCTAssertEqual(m.replyingTo, ref); XCTAssertTrue(m.shots.shots.isEmpty)
        m.capture.close()
        XCTAssertFalse(m.capture.isOpen)
    }

    /// The Mac is gone: the sheet keeps the picture and the note and says why; Try again sends it once it is back.
    func testAFailureStaysInTheSheetAndTryAgainSendsIt() async throws {
        let m = model()
        m.draft = "mine"
        stub.goOffline()
        m.capture.open(picture); m.capture.note = "look"
        m.capture.send(); await settled(m.capture)
        guard case .failed(let why) = m.capture.phase else { return XCTFail("\(m.capture.phase)") }
        XCTAssertEqual(why, BridgeError.unreachable.words)
        XCTAssertEqual(CaptureWords.notSent(why), "Not sent: your Mac is not answering. Is it on?")
        XCTAssertEqual(m.capture.note, "look"); XCTAssertNotNil(m.capture.shot?.picture); XCTAssertTrue(m.capture.canSend)
        XCTAssertEqual(m.draft, "mine"); XCTAssertNil(m.waiting, "nothing waits in the box to be sent later")
        try stub.goOnline()
        m.capture.send(); await settled(m.capture)
        XCTAssertEqual(m.capture.phase, .sent); XCTAssertEqual(uploads, 1); XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(m.draft, "mine")
    }

    /// The picture got there and the message did not: Try again uploads nothing twice.
    func testTryAgainAfterAFailedMessageUploadsOnce() async {
        let m = model()
        var calls: [String] = []
        m.capture.deliver = { words, path in calls.append(words + "|" + path); return calls.count == 1 ? "the Mac said no" : nil }
        m.capture.open(picture)
        m.capture.send(); await settled(m.capture)
        XCTAssertEqual(m.capture.phase, .failed("the Mac said no"))
        m.capture.send(); await settled(m.capture)
        XCTAssertEqual(m.capture.phase, .sent)
        XCTAssertEqual(uploads, 1); XCTAssertEqual(calls.count, 2); XCTAssertEqual(calls.first, calls.last)
        XCTAssertTrue(calls[0].hasPrefix("(screenshot only)\n(shot from: Song editor, bar 12; 834 by 1194)|/tmp/"), calls[0])
    }

    func testCancelSendsNothingAndWithoutAPictureThereIsNoSend() async {
        let host = Host(); host.from = nil
        let m = model(host)
        m.capture.open(picture); m.capture.note = "no"
        XCTAssertEqual(m.capture.shot?.place, "Test App", "no words of its own: the app's name")
        m.capture.close()
        XCTAssertFalse(m.capture.isOpen); XCTAssertEqual(m.capture.note, "")
        m.capture.open(nil)
        XCTAssertFalse(m.capture.canSend); m.capture.send()
        XCTAssertEqual(m.capture.phase, .ready)
        XCTAssertEqual(uploads, 0); XCTAssertEqual(sent, [])
    }

    func testTheButtonIsThereOnlyWithABridge() async {
        let m = model()
        XCTAssertFalse(m.captureOffered, "nobody has answered yet")
        await m.monitor.tick()
        XCTAssertTrue(m.captureOffered)
        stub.goOffline(); await m.monitor.tick()
        XCTAssertTrue(m.captureOffered, "the Mac is only asleep: it stays, and the sheet says why nothing goes")
        let none = model(url: "https://\(BridgeConfig.noBridgeHost)/")
        await none.monitor.tick()
        XCTAssertFalse(none.captureOffered)
        let plain = StubBridge(); try? plain.start(); defer { plain.stop() }
        plain.setCapabilities(terminal: false)
        let old = model(url: plain.url)
        await old.monitor.tick()
        XCTAssertFalse(old.captureOffered, "a server that takes no messages for Claude")
    }

    /// `CaptureButton(always: true)`: with no Mac a tap says what is missing, in one sentence, and takes no picture. A Mac that is only
    /// away is not missing. An app whose chat is never Claude's on a Mac has no button at all.
    func testWithoutAMacTheButtonSaysWhatIsMissing() async {
        let none = model(url: "https://\(BridgeConfig.noBridgeHost)/")
        XCTAssertTrue(none.capturePossible)
        XCTAssertTrue(none.captureLacksMac, "no address and no pairing: known before anybody is asked")
        none.capture.openWithoutMac()
        XCTAssertTrue(none.capture.isOpen); XCTAssertTrue(none.capture.lacksMac); XCTAssertNil(none.capture.shot)
        XCTAssertFalse(none.capture.canTake, "one sheet at a time"); XCTAssertFalse(none.capture.canSend)
        none.capture.open(picture); XCTAssertNil(none.capture.shot)
        none.capture.close()
        XCTAssertFalse(none.capture.isOpen); XCTAssertTrue(none.capture.canTake)
        XCTAssertEqual(CaptureWords.noMac, "Screenshots go to Claude Code on your Mac, and this app is not connected to one yet.")

        let m = model()
        XCTAssertFalse(m.captureLacksMac, "nobody has answered yet: the sheet finds out")
        await m.monitor.tick(); XCTAssertFalse(m.captureLacksMac)
        stub.goOffline(); await m.monitor.tick(); XCTAssertFalse(m.captureLacksMac, "asleep is not missing")

        let plain = StubBridge(); try? plain.start(); defer { plain.stop() }
        plain.setCapabilities(terminal: false)
        let old = model(url: plain.url); await old.monitor.tick()
        XCTAssertTrue(old.captureLacksMac, "it answers, and takes no messages for Claude")

        let store = Host(); store.terminalTab = false
        XCTAssertFalse(model(store).capturePossible)
    }

    /// A Mac paired through the relay has no address: it is not missing.
    func testAPairedMacWithoutAnAddressIsNotMissing() async {
        NativeRelay.shared.install(mode: { .auto }, paired: { true }, via: { _ in nil })
        defer { NativeRelay.shared.uninstall() }
        XCTAssertFalse(model(url: "https://\(BridgeConfig.noBridgeHost)/").captureLacksMac)
    }

    /// A filled password field and a marked view are painted over; an empty one and an ordinary field are not.
    func testAPasswordIsPaintedOver() {
        let all = CGRect(x: 0, y: 0, width: 100, height: 60)
        let rects = CaptureCover.rects([.init(frame: CGRect(x: 10, y: 10, width: 30, height: 10), secret: true, filled: true),
                                        .init(frame: CGRect(x: 10, y: 40, width: 30, height: 10), secret: true, filled: false),
                                        .init(frame: CGRect(x: 60, y: 10, width: 30, height: 10), secret: false, filled: true),
                                        .init(frame: CGRect(x: 400, y: 10, width: 30, height: 10), secret: true, filled: true)], in: all)
        XCTAssertEqual(rects, [CGRect(x: 8, y: 8, width: 34, height: 14)])
        let c = Self.context(100, 60)
        c.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)); c.fill(all)
        CaptureCover.paint(rects, in: c)
        let px = c.data!.assumingMemoryBound(to: UInt8.self)
        func red(_ x: Int, _ y: Int) -> UInt8 { px[(59 - y) * c.bytesPerRow + x * 4] }
        XCTAssertLessThan(red(25, 15), 60); XCTAssertEqual(red(75, 15), 255); XCTAssertEqual(red(25, 45), 255)
    }
}
